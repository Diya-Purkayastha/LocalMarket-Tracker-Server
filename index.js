const express = require('express');
const cors = require('cors');
const dotenv = require('dotenv');
const { MongoClient, ServerApiVersion, ObjectId } = require('mongodb');
const admin = require("firebase-admin");
const jwt = require('jsonwebtoken');
const Stripe = require('stripe');


dotenv.config();

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

const app = express();
const port = process.env.PORT || 5000;

// Middleware
app.use(cors());
app.use(express.json());


const decodedKey = Buffer.from(process.env.FB_SERVICE_KEY, 'base64').toString('utf8');
const serviceAccount = JSON.parse(decodedKey);

admin.initializeApp({
    credential: admin.credential.cert(serviceAccount)
});


//MONGODB
const uri = `mongodb+srv://${process.env.DB_USER}:${process.env.DB_PASS}@cluster0.9yj1zgc.mongodb.net/?retryWrites=true&w=majority&appName=Cluster0`;

// Create a MongoClient with a MongoClientOptions object to set the Stable API version
const client = new MongoClient(uri, {
    serverApi: {
        version: ServerApiVersion.v1,
        strict: true,
        deprecationErrors: true,
    }
});

async function run() {
    try {
        // Connect the client to the server	(optional starting in v4.7)

        const db = client.db('priceTrackerDB'); // database name
        const usersCollection = db.collection('users');
        const productsCollection = db.collection('products');
        const adsCollection = db.collection('ads');
        const watchlistCollection = db.collection('watchlist');
        const ordersCollection = db.collection('orders');
        const reviewsCollection = db.collection('reviews');

        //token middleware
        const verifyFirebaseToken = (req, res, next) => {
            const authHeader = req.headers.authorization;

            if (!authHeader || !authHeader.startsWith("Bearer ")) {
                return res.status(401).json({ message: "Unauthorized" });
            }

            const token = authHeader.split(" ")[1];

            try {
                const decoded = jwt.verify(token, process.env.JWT_SECRET);
                req.decoded = decoded; // attach decoded user info
                next();
            } catch (error) {
                return res.status(403).json({ message: "Invalid/Expired token" });
            }
        };


        const verifyAdmin = async (req, res, next) => {
            const email = req.decoded.email;
            const query = { email }
            const user = await usersCollection.findOne(query);
            if (!user || user.role !== 'admin') {
                return res.status(403).send({ message: 'forbidden access' })
            }
            next();
        }

        const verifyVendor = async (req, res, next) => {
            const email = req.decoded.email;
            const query = { email }
            const user = await usersCollection.findOne(query);
            if (!user || user.role !== 'vendor') {
                return res.status(403).send({ message: 'forbidden access' })
            }
            next();
        }

        //jwt token
        app.post("/jwt", async (req, res) => {
            const { email } = req.body;
            const user = { email }
            const token = jwt.sign(user, process.env.JWT_SECRET, { expiresIn: "1d" });
            console.log(token)
            res.send({ token });
        });



        //payment
        app.post('/api/create-payment-intent', verifyFirebaseToken, async (req, res) => {
            try {
                const { productId, productName, marketName, price } = req.body;

                // Stripe expects cents → 10.00 USD = 1000
                const amountInCents = Math.round(price * 100);

                const paymentIntent = await stripe.paymentIntents.create({
                    amount: amountInCents,
                    currency: 'usd',
                    payment_method_types: ['card'],
                    metadata: {
                        productId,
                        productName,
                        marketName,
                        userEmail: req.decoded.email
                    }
                });

                res.send({ clientSecret: paymentIntent.client_secret });
            } catch (err) {
                console.error('Payment Intent Error:', err);
                res.status(500).send({ message: 'Failed to create payment intent' });
            }
        });

        // ✅ 2. Store order after successful payment
        app.post('/api/save-order', verifyFirebaseToken, async (req, res) => {
            try {
                const { productId, productName, marketName, price } = req.body;

                const orderDoc = {
                    productId,
                    productName,
                    marketName,
                    price,
                    userEmail: req.decoded.email,
                    date: new Date(),
                    status: 'paid'
                };

                const result = await ordersCollection.insertOne(orderDoc);
                res.send({ message: 'Order saved', insertedId: result.insertedId });
            } catch (err) {
                console.error('Order Save Error:', err);
                res.status(500).send({ message: 'Failed to save order' });
            }
        });



        app.get("/api/user/dashboard-stats", verifyFirebaseToken, async (req, res) => {
            try {
                const email = req.query.email;  // frontend will send user.email

                // Get watchlist count
                const watchlistCount = await watchlistCollection.countDocuments({ userEmail: email });

                // Get order count
                const orderCount = await ordersCollection.countDocuments({ userEmail: email });

                // Get user role
                const user = await usersCollection.findOne({ email });

                res.json({
                    watchlistCount,
                    orderCount,
                    role: user?.role || "user"
                });
            } catch (err) {
                console.error("Dashboard stats error:", err);
                res.status(500).json({ message: "Failed to fetch dashboard stats" });
            }
        });

        app.get("/api/vendor/dashboard-stats", verifyFirebaseToken, verifyVendor, async (req, res) => {
            try {
                const email = req.query.email;

                // Total products by vendor
                const totalProducts = await productsCollection.countDocuments({ vendorEmail: email });

                // Approved products
                const approvedProducts = await productsCollection.countDocuments({
                    vendorEmail: email,
                    status: "approved",
                });

                // Pending products
                const pendingProducts = await productsCollection.countDocuments({
                    vendorEmail: email,
                    status: "pending",
                });

                // Rejected products
                const rejectedProducts = await productsCollection.countDocuments({
                    vendorEmail: email,
                    status: "rejected",
                });

                const vendor = await usersCollection.findOne({ email });

                res.json({
                    totalProducts,
                    approvedProducts,
                    pendingProducts,
                    rejectedProducts,
                    role: vendor?.role || "vendor",
                });
            } catch (err) {
                console.error("Vendor dashboard stats error:", err);
                res.status(500).json({ message: "Failed to fetch vendor dashboard stats" });
            }
        });

        app.get("/api/admin/dashboard-stats", verifyFirebaseToken, verifyAdmin, async (req, res) => {
            try {
                // Total users
                const totalUsers = await usersCollection.countDocuments();

                // Total products
                const totalProducts = await productsCollection.countDocuments();
                const approvedProducts = await productsCollection.countDocuments({ status: "approved" });
                const pendingProducts = await productsCollection.countDocuments({ status: "pending" });

                // Total orders
                const totalOrders = await ordersCollection.countDocuments();

                // Total ads
                const totalAds = await adsCollection.countDocuments();

                res.json({
                    totalUsers,
                    totalProducts,
                    approvedProducts,
                    pendingProducts,
                    totalOrders,
                    totalAds,
                });
            } catch (err) {
                console.error("Admin dashboard stats error:", err);
                res.status(500).json({ message: "Failed to fetch admin dashboard stats" });
            }
        });



        app.get("/users/search", async (req, res) => {
            const emailQuery = req.query.email || "";
            const page = parseInt(req.query.page) || 1;
            const limit = parseInt(req.query.limit) || 10;

            const regex = new RegExp(emailQuery, "i");

            try {
                const total = await usersCollection.countDocuments({ email: { $regex: regex } });

                const users = await usersCollection
                    .find({ email: { $regex: regex } })
                    .skip((page - 1) * limit)
                    .limit(limit)
                    .toArray();

                res.send({
                    users,
                    totalPages: Math.ceil(total / limit),
                    currentPage: page,
                    total,
                });
            } catch (error) {
                console.error("Error searching users", error);
                res.status(500).send({ message: "Error searching users" });
            }
        });


        // GET: Get user role by email
        app.get('/users/:email/role', async (req, res) => {
            try {
                const email = req.params.email;

                if (!email) {
                    return res.status(400).send({ message: 'Email is required' });
                }

                const user = await usersCollection.findOne({ email });

                if (!user) {
                    return res.status(404).send({ message: 'User not found' });
                }

                res.send({ role: user.role || 'user' });
            } catch (error) {
                console.error('Error getting user role:', error);
                res.status(500).send({ message: 'Failed to get role' });
            }
        });


        app.post('/users', async (req, res) => {
            const email = req.body.email;
            const userExists = await usersCollection.findOne({ email })
            if (userExists) {
                // update last log in
                return res.status(200).send({ message: 'User already exists', inserted: false });
            }
            const user = req.body;
            const result = await usersCollection.insertOne(user);
            res.send(result);
        })

        app.patch("/users/:id/role", verifyFirebaseToken, verifyAdmin, async (req, res) => {
            const { id } = req.params;
            const { role } = req.body;

            if (!["admin", "user", "vendor"].includes(role)) {
                return res.status(400).send({ success: false, message: "Invalid role" });
            }

            try {
                const targetUser = await usersCollection.findOne({ _id: new ObjectId(id) });
                if (!targetUser) {
                    return res.status(404).send({ success: false, message: "User not found" });
                }

                // Prevent changing default admin
                if (targetUser.email === process.env.DEFAULT_ADMIN_EMAIL) {
                    return res.status(403).send({ success: false, message: "Cannot modify default admin" });
                }

                const result = await usersCollection.updateOne(
                    { _id: new ObjectId(id) },
                    { $set: { role } }
                );

                if (result.modifiedCount > 0) {
                    return res.send({ success: true, message: `User role updated to ${role}` });
                } else {
                    return res.status(400).send({ success: false, message: "No changes made (same role?)" });
                }
            } catch (error) {
                console.error("Error updating user role", error);
                return res.status(500).send({ success: false, message: "Failed to update user role" });
            }
        });






        //product api
        app.get('/api/products', async (req, res) => {
            try {
                const { sort = 'desc', date, startDate, endDate, page = 1, limit = 10 } = req.query;
                const skip = (parseInt(page) - 1) * parseInt(limit);

                const query = { status: 'approved' };

                if (date) {
                    query.date = date;
                } else if (startDate && endDate) {
                    query.date = { $gte: startDate, $lte: endDate };
                }

                const sortOrder = sort === 'asc' ? 1 : -1;

                const total = await productsCollection.countDocuments(query);
                const products = await productsCollection
                    .find(query)
                    .sort({ pricePerUnit: sortOrder })
                    .skip(skip)
                    .limit(parseInt(limit))
                    .toArray();

                res.json({ products, total, pages: Math.ceil(total / limit), page: parseInt(page) });
            } catch (err) {
                res.status(500).json({ message: 'Failed to fetch products' });
            }
        });

        // //single product for details page
        app.get('/api/products/:id', async (req, res) => {
            try {
                const { id } = req.params;
                const product = await productsCollection.findOne({ _id: new ObjectId(id) }); // convert to ObjectId

                if (!product) {
                    return res.status(404).json({ message: 'Product not found' });
                }

                res.json(product);
            } catch (err) {
                console.error('Error fetching product:', err);
                res.status(500).json({ message: 'Failed to fetch product details' });
            }
        });


        //admin products
        // GET all products
        app.get('/api/admin/products', verifyFirebaseToken, verifyAdmin, async (req, res) => {
            try {
                const products = await productsCollection
                    .find()
                    .sort({ date: -1 })
                    .toArray();
                res.json(products);
            } catch (err) {
                res.status(500).json({ message: 'Failed to fetch products' });
            }
        });

        // PATCH approve or reject product
        app.patch('/api/admin/products/:id', verifyFirebaseToken, verifyAdmin, async (req, res) => {
            try {
                const productId = req.params.id;
                const { status } = req.body;

                if (!['approved', 'pending', 'rejected'].includes(status)) {
                    return res.status(400).json({ message: 'Invalid status' });
                }

                const result = await productsCollection.updateOne(
                    { _id: new ObjectId(productId) },
                    { $set: { status } }
                );

                res.json({ message: 'Product status updated', modified: result.modifiedCount });
            } catch (err) {
                res.status(500).json({ message: 'Error updating product status' });
            }
        });

        // PATCH rejection with reason
        app.patch('/api/admin/products/:id/rejection', verifyFirebaseToken, verifyAdmin, async (req, res) => {
            try {
                const productId = req.params.id;
                const { feedback } = req.body;

                const result = await productsCollection.updateOne(
                    { _id: new ObjectId(productId) },
                    {
                        $set: {
                            status: 'rejected',
                            rejectionFeedback: feedback,
                        }
                    }
                );

                res.json({ message: 'Product rejected with feedback', modified: result.modifiedCount });
            } catch (err) {
                res.status(500).json({ message: 'Error rejecting product' });
            }
        });

        // DELETE product
        app.delete('/api/admin/products/:id', verifyFirebaseToken, verifyAdmin, async (req, res) => {
            try {
                const productId = req.params.id;
                const result = await productsCollection.deleteOne({ _id: new ObjectId(productId) });

                if (result.deletedCount === 0) {
                    return res.status(404).json({ message: 'Product not found' });
                }

                res.json({ message: 'Product deleted' });
            } catch (err) {
                res.status(500).json({ message: 'Error deleting product' });
            }
        });

        // GET all advertisements
        app.get('/api/admin/advertisements', verifyFirebaseToken, verifyAdmin, async (req, res) => {
            try {
                const ads = await adsCollection
                    .find()
                    .sort({ createdAt: -1 })
                    .toArray();

                res.json(ads);
            } catch (err) {
                res.status(500).json({ message: 'Failed to fetch advertisements' });
            }
        });

        // PATCH ad status
        app.patch('/api/admin/advertisements/:id', verifyFirebaseToken, verifyAdmin, async (req, res) => {
            try {
                const adId = req.params.id;
                const { status } = req.body;

                if (!['approved', 'pending', 'rejected'].includes(status)) {
                    return res.status(400).json({ message: 'Invalid status' });
                }

                const result = await adsCollection.updateOne(
                    { _id: new ObjectId(adId) },
                    { $set: { status } }
                );

                res.json({ message: 'Ad status updated', modified: result.modifiedCount });
            } catch (err) {
                res.status(500).json({ message: 'Error updating ad status' });
            }
        });

        // DELETE advertisement
        app.delete('/api/admin/advertisements/:id', verifyFirebaseToken, verifyAdmin, async (req, res) => {
            try {
                const adId = req.params.id;
                const result = await adsCollection.deleteOne({ _id: new ObjectId(adId) });

                if (result.deletedCount === 0) {
                    return res.status(404).json({ message: 'Advertisement not found' });
                }

                res.json({ message: 'Advertisement deleted' });
            } catch (err) {
                res.status(500).json({ message: 'Error deleting advertisement' });
            }
        });
        // GET all orders
        app.get('/api/admin/orders', verifyFirebaseToken, verifyAdmin, async (req, res) => {
            try {
                const orders = await ordersCollection
                    .find()
                    .sort({ date: -1 })
                    .toArray();

                res.json(orders);
            } catch (err) {
                res.status(500).json({ message: 'Failed to fetch orders' });
            }
        });



        //users api's
        app.get('/api/user/watchlist', verifyFirebaseToken, async (req, res) => {
            try {
                const email = req.decoded.email;
                const items = await watchlistCollection.find({ userEmail: email }).toArray();
                res.json(items);
            } catch (err) {
                res.status(500).json({ message: 'Error fetching watchlist' });
            }
        });

        app.post('/api/user/watchlist', verifyFirebaseToken, async (req, res) => {
            try {
                const watchItem = req.body;
                watchItem.userEmail = req.decoded.email;
                watchItem.addedAt = new Date();

                // Prevent duplicate
                const exists = await watchlistCollection.findOne({
                    userEmail: watchItem.userEmail,
                    productId: watchItem.productId
                });
                if (exists) return res.status(409).json({ message: 'Already in watchlist' });

                const result = await watchlistCollection.insertOne(watchItem);
                res.json({ message: 'Added to watchlist', insertedId: result.insertedId });
            } catch (err) {
                res.status(500).json({ message: 'Error adding to watchlist' });
            }
        });

        app.delete('/api/user/watchlist/:id', verifyFirebaseToken, async (req, res) => {
            try {
                const id = req.params.id;
                const email = req.decoded.email;

                const result = await watchlistCollection.deleteOne({
                    _id: new ObjectId(id),
                    userEmail: email
                });

                if (result.deletedCount === 0) {
                    return res.status(404).json({ message: 'Item not found' });
                }

                res.json({ message: 'Removed from watchlist' });
            } catch (err) {
                res.status(500).json({ message: 'Error removing from watchlist' });
            }
        });

        app.get('/api/user/orders', verifyFirebaseToken, async (req, res) => {
            try {
                const email = req.decoded.email;
                const orders = await ordersCollection.find({ userEmail: email }).sort({ date: -1 }).toArray();
                res.json(orders);
            } catch (err) {
                res.status(500).json({ message: 'Error fetching orders' });
            }
        });

        app.post('/api/user/reviews', verifyFirebaseToken, async (req, res) => {
            try {
                const { productId, comment, rating } = req.body;
                const review = {
                    productId,
                    userEmail: req.decoded.email,
                    userName: req.decoded.name,
                    rating: parseInt(rating),
                    comment,
                    createdAt: new Date()
                };
                const result = await reviewsCollection.insertOne(review);
                res.json({ message: 'Review submitted', insertedId: result.insertedId });
            } catch (err) {
                res.status(500).json({ message: 'Error submitting review' });
            }
        });

        app.get('/api/reviews', async (req, res) => {
            const productId = req.query.productId;
            const reviews = await reviewsCollection
                .find({ productId })
                .sort({ createdAt: -1 })
                .toArray();
            res.json(reviews);
        });

        app.get('/api/compare', verifyFirebaseToken, async (req, res) => {
            try {
                const productId = req.query.productId;
                if (!productId) return res.status(400).json({ message: 'Product ID required' });

                const product = await productsCollection.findOne(
                    { _id: new ObjectId(productId) },
                    { projection: { prices: 1, marketName: 1, items: 1 } }
                );

                if (!product || !product.prices) {
                    return res.status(404).json({ message: 'Price history not found' });
                }

                res.json({ marketName: product.marketName, priceHistory: product.prices });
            } catch (err) {
                res.status(500).json({ message: 'Error fetching price comparison' });
            }
        });




        //vendor api's
        app.get('/api/vendor/products', verifyFirebaseToken, verifyVendor, async (req, res) => {
            try {
                const products = await productsCollection
                    .find({ vendorEmail: req.decoded.email })
                    .sort({ createdAt: -1 })
                    .toArray();
                res.json(products);
            } catch (err) {
                res.status(500).json({ message: 'Error fetching products' });
            }
        });

        app.post('/api/vendor/products', verifyFirebaseToken, verifyVendor, async (req, res) => {
            try {
                const product = req.body;
                product.vendorEmail = req.decoded.email;
                product.vendorName = req.decoded.name || req.decoded.displayName || "";
                product.status = 'pending';
                product.createdAt = new Date();

                const result = await productsCollection.insertOne(product);
                res.json({ message: 'Product submitted for approval', insertedId: result.insertedId });
            } catch (err) {
                console.error("Error adding product:", err);
                res.status(500).json({ message: 'Error adding product', error: err.message });
            }
        });


        app.put('/api/vendor/products/:id', verifyFirebaseToken, verifyVendor, async (req, res) => {
            try {
                const productId = req.params.id;
                const updateData = req.body;

                const result = await productsCollection.updateOne(
                    { _id: new ObjectId(productId), vendorEmail: req.decoded.email },
                    { $set: updateData }
                );

                res.json({ message: 'Product updated', modified: result.modifiedCount });
            } catch (err) {
                res.status(500).json({ message: 'Error updating product' });
            }
        });

        app.delete('/api/vendor/products/:id', verifyFirebaseToken, verifyVendor, async (req, res) => {
            try {
                const productId = req.params.id;
                const result = await productsCollection.deleteOne({
                    _id: new ObjectId(productId),
                    vendorEmail: req.user.email
                });

                if (result.deletedCount === 0) {
                    return res.status(404).json({ message: 'Product not found or unauthorized' });
                }

                res.json({ message: 'Product deleted' });
            } catch (err) {
                res.status(500).json({ message: 'Error deleting product' });
            }
        });
        //think about this part
        app.get('/api/vendor/product/:id', verifyFirebaseToken, async (req, res) => {
            const id = req.params.id;
            const product = await productsCollection.findOne({ _id: new ObjectId(id) });
            res.send(product);
        });

        app.patch('/api/vendor/product/:id', verifyFirebaseToken, async (req, res) => {
            const id = req.params.id;
            const update = req.body;
            const result = await productsCollection.updateOne(
                { _id: new ObjectId(id) },
                { $set: update }
            );
            res.send(result);
        });

        ///ads of vendor
        app.post('/api/vendor/advertisements', verifyFirebaseToken, verifyVendor, async (req, res) => {
            try {
                const ad = req.body;
                ad.vendorEmail = req.decoded.email;
                ad.status = 'pending';
                ad.createdAt = new Date();

                const result = await adsCollection.insertOne(ad);
                res.json({ message: 'Advertisement submitted', insertedId: result.insertedId });
            } catch (err) {
                res.status(500).json({ message: 'Error adding ad' });
            }
        });
        app.get('/api/vendor/advertisements', verifyFirebaseToken, verifyVendor, async (req, res) => {
            try {
                const ads = await adsCollection
                    .find({ vendorEmail: req.decoded.email })
                    .sort({ createdAt: -1 })
                    .toArray();
                res.json(ads);
            } catch (err) {
                res.status(500).json({ message: 'Error fetching ads' });
            }
        });
        app.put('/api/vendor/advertisements/:id', verifyFirebaseToken, verifyVendor, async (req, res) => {
            try {
                const adId = req.params.id;
                const update = req.body;

                const result = await adsCollection.updateOne(
                    { _id: new ObjectId(adId), vendorEmail: req.decoded.email },
                    { $set: update }
                );

                res.json({ message: 'Ad updated', modified: result.modifiedCount });
            } catch (err) {
                res.status(500).json({ message: 'Error updating ad' });
            }
        });
        app.delete('/api/vendor/advertisements/:id', verifyFirebaseToken, verifyVendor, async (req, res) => {
            try {
                const adId = req.params.id;

                const result = await adsCollection.deleteOne({
                    _id: new ObjectId(adId),
                    vendorEmail: req.decoded.email
                });

                if (result.deletedCount === 0) {
                    return res.status(404).json({ message: 'Ad not found or unauthorized' });
                }

                res.json({ message: 'Ad deleted' });
            } catch (err) {
                res.status(500).json({ message: 'Error deleting ad' });
            }
        });




        // await client.connect();
        // Send a ping to confirm a successful connection
        // await client.db("admin").command({ ping: 1 });
        // console.log("Pinged your deployment. You successfully connected to MongoDB!");
    } finally {
        // Ensures that the client will close when you finish/error
        // await client.close();
    }
}
run().catch(console.dir);



// Sample route
app.get('/', (req, res) => {
    res.send('local price tracker Server is running');
});

// Start the server
app.listen(port, () => {
    console.log(`Server is listening on port ${port}`);
});